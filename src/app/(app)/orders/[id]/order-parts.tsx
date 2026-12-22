"use client";

import { confirmBox } from "@/components/ask";
import {
  ArrowLeftRight,
  Ban,
  Info,
  ListChecks,
  PackageCheck,
  Pencil,
  Plus,
  Repeat,
  Trash2,
  Undo2,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { PrintPicker, type PrintChoice } from "@/components/prints";
import { pieceCost } from "@/lib/offer";
import { NO_PRINT } from "@/lib/prints-look";
import { askShortAgain } from "../../riders/actions";
import { deleteOrder, editOrder, editOrderItems, markRefund, settleItem } from "../actions";
import { GIFT_SIZES } from "@/lib/gift";
import { returnToOrders } from "../list-place";
import { type ActionView, type Company, type OrderCard, StepsModal } from "../order-actions";

// The card at the top right of an order: what can be done with it now.
// An order on its way can be moved along or cancelled; a delivered one can
// come back (return) or be swapped (exchange).
export function OutcomeActions({
  order,
  companies,
  currency,
}: {
  order: OrderCard;
  companies: Company[];
  currency: string;
}) {
  const [view, setView] = useState<ActionView | null>(null);
  const delivered = order.stage === "delivered";
  if (order.stage === "closed") return null;
  // Once exchanged, what comes next happens on the order that replaced it.
  const swapped = delivered ? order.exchangedWith : null;

  return (
    <section
      data-outcome-actions
      className="card border-brand-100 bg-gradient-to-br from-white to-brand-50 p-4"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand">
          {delivered ? <ArrowLeftRight className="size-5" /> : <ListChecks className="size-5" />}
        </span>
        <div>
          <h2 className="text-base font-bold">
            {delivered ? "Post-Delivery Actions" : "Order Actions"}
          </h2>
          <p className="text-xs text-stone-600">
            {delivered
              ? "Start a return or exchange for this delivered order."
              : "Move this order to its next step, or cancel it."}
          </p>
        </div>
      </div>
      <div className={"mt-3 grid grid-cols-2 gap-2" + (swapped ? " hidden" : "")}>
        {delivered ? (
          <>
            <button type="button" onClick={() => setView("return")} className="btn justify-center">
              <Undo2 className="size-4" /> Create Return
            </button>
            <Link
              href={`/orders/new?exchange=${order.id}`}
              className="btn-secondary justify-center border-brand-200 text-brand"
            >
              <Repeat className="size-4" /> Create Exchange
            </Link>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setView("steps")} className="btn justify-center">
              <ListChecks className="size-4" /> Update Steps
            </button>
            <button
              type="button"
              onClick={() => setView("cancel")}
              className="btn-secondary justify-center text-rose-700"
            >
              <Ban className="size-4" /> Cancel Order
            </button>
          </>
        )}
      </div>
      <p className="mt-3 flex items-start gap-2 text-xs text-stone-600">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        {swapped
          ? `This order was exchanged with ${swapped}. A return or another exchange is made on that order, since the customer now has its pieces.`
          : delivered
            ? "The customer sends it back, or swaps it for something else."
            : "A return or an exchange can be started once the order is delivered."}
      </p>
      {delivered && (
        <button
          type="button"
          onClick={() => setView("steps")}
          className="mt-2 cursor-pointer text-xs font-semibold text-brand hover:underline"
        >
          Change the steps or the delivery charge
        </button>
      )}
      {view && (
        <StepsModal
          key={view}
          order={order}
          companies={companies}
          currency={currency}
          start={view}
          onClose={() => setView(null)}
        />
      )}
    </section>
  );
}

export type BackItem = {
  id: string;
  label: string;
  sku: string;
  quantity: number;
  // null while it has not arrived.
  // "kept": the customer keeps it; it was never on its way back.
  state: "stock" | "discarded" | "none" | "kept" | null;
  when: string | null;
};

// The pieces that are on their way back to you (from a return, an exchange,
// or a parcel refused at the door). Each one is settled once it arrives:
// put back into stock, or discarded. Until then stock is not touched.
//
// A choice made by mistake can be put right afterwards by an Owner or the
// System Admin (`canFix`): "Change" beside a settled piece offers the other
// choices, and stock follows.
export function ItemsBack({
  title,
  subtitle,
  items,
  canFix = false,
}: {
  title: string;
  subtitle: string;
  items: BackItem[];
  canFix?: boolean;
}) {
  const [working, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The settled piece whose other choices are on show.
  const [fixing, setFixing] = useState<string | null>(null);
  const settle = async (
    id: string,
    state: "stock" | "discarded" | "none" | "waiting",
    ask?: { title: string; text: string; yes: string; danger?: boolean },
    was?: "stock" | "discarded",
  ) => {
    if (ask && !(await confirmBox(ask.text, ask))) return;
    startWork(async () => {
      const result = await settleItem(id, state, was);
      setError(result?.error ?? null);
      setNotice(result?.ok && result.ok !== "Saved." ? result.ok : null);
      setFixing(null);
    });
  };
  // Putting a settled piece right: what each other choice does to stock.
  const fixes = (item: BackItem, was: "stock" | "discarded") => {
    const piece = `${item.quantity} × ${item.label}`;
    const out =
      was === "stock"
        ? ` ${item.quantity === 1 ? "It is" : "They are"} taken out of stock again.`
        : " Stock does not change.";
    return [
      ...(was === "discarded"
        ? [
            {
              state: "stock" as const,
              label: "Back in stock",
              title: `Back in stock after all: ${piece}`,
              text: `It was marked as discarded. Put it into stock instead? ${item.quantity === 1 ? "The piece is" : "The pieces are"} added to stock.`,
              yes: "Yes, back in stock",
            },
          ]
        : [
            {
              state: "discarded" as const,
              label: "Discarded",
              title: `Discarded after all: ${piece}`,
              text: `It was put back into stock. Mark it as discarded instead?${out}`,
              yes: "Yes, discarded",
              danger: true,
            },
          ]),
      {
        state: "waiting" as const,
        label: "Not received yet",
        title: `Not received yet: ${piece}`,
        text: `It was marked as ${was === "stock" ? "back in stock" : "discarded"}. Mark it as not received yet instead?${out}`,
        yes: "Yes, not received yet",
      },
      {
        state: "none" as const,
        label: "Not coming back",
        title: `Not coming back: ${piece}`,
        text: `It was marked as ${was === "stock" ? "back in stock" : "discarded"}. Mark it as not coming back instead?${out}`,
        yes: "Yes, not coming back",
      },
    ];
  };
  const change = (item: BackItem, was: "stock" | "discarded") =>
    canFix &&
    (fixing === item.id ? (
      <span className="flex w-full flex-wrap items-center justify-end gap-1.5" data-fix-choices>
        <span className="text-xs text-stone-600">Change to:</span>
        {fixes(item, was).map((fix) => (
          <button
            key={fix.state}
            type="button"
            disabled={working}
            onClick={() => settle(item.id, fix.state, fix, was)}
            className={"btn-secondary btn-sm" + (fix.danger ? " text-rose-700" : "")}
          >
            {fix.label}
          </button>
        ))}
        <button
          type="button"
          disabled={working}
          onClick={() => setFixing(null)}
          className="cursor-pointer px-1 text-xs font-semibold text-stone-600 hover:underline"
        >
          Cancel
        </button>
      </span>
    ) : (
      <button
        type="button"
        data-fix-item
        disabled={working}
        onClick={() => {
          setError(null);
          setNotice(null);
          setFixing(item.id);
        }}
        aria-label={`Change: ${item.quantity} × ${item.label}`}
        title="Marked wrongly? Change it"
        className="flex cursor-pointer items-center gap-1 text-xs font-semibold text-brand hover:underline"
      >
        <Pencil className="size-3.5" /> Change
      </button>
    ));
  const waiting = items.filter((item) => item.state === null).length;

  return (
    <section className="card" data-items-back>
      <header className="flex items-center gap-2.5 px-4 pt-4 pb-2">
        <PackageCheck className="size-5 text-brand" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">{title}</h2>
          <p className="text-xs text-stone-600">{subtitle}</p>
        </div>
        <span
          data-waiting
          className={
            "rounded-full px-2.5 py-1 text-xs font-bold " +
            (waiting ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700")
          }
        >
          {waiting ? `${waiting} not received yet` : "All settled"}
        </span>
      </header>
      <ul className="divide-y divide-stone-100 px-4 pb-3">
        {items.map((item) => (
          <li key={item.id} data-back-item={item.sku} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="font-semibold">
                {item.quantity} × {item.label}
              </span>
              <span className="block text-xs text-stone-500">{item.sku}</span>
            </span>
            {item.state === "stock" && (
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700">
                Back in stock{item.when ? ` · ${item.when}` : ""}
              </span>
            )}
            {item.state === "stock" && change(item, "stock")}
            {item.state === "discarded" && (
              <span className="rounded-full bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-700">
                Discarded{item.when ? ` · ${item.when}` : ""}
              </span>
            )}
            {item.state === "discarded" && change(item, "discarded")}
            {item.state === "kept" && (
              <span
                data-kept
                className="rounded-full bg-sky-100 px-2.5 py-1 text-xs font-bold text-sky-800"
              >
                Kept by the customer
              </span>
            )}
            {item.state === "none" && (
              <>
                <span className="rounded-full bg-stone-200 px-2.5 py-1 text-xs font-bold text-stone-700">
                  Not coming back
                </span>
                <button
                  type="button"
                  disabled={working}
                  onClick={() => settle(item.id, "waiting")}
                  className="cursor-pointer text-xs font-semibold text-brand hover:underline"
                >
                  Undo
                </button>
              </>
            )}
            {item.state === null && (
              <span className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={working}
                  onClick={() =>
                    settle(
                      item.id,
                      "stock",
                      {
                        title: `Back in stock: ${item.quantity} × ${item.label}`,
                        text: canFix
                          ? "Put this back into stock? Only do it when the piece is in your hands."
                          : "Put this back into stock? Only do it when the piece is in your hands: only an Owner can change it afterwards.",
                        yes: "Yes, back in stock",
                      },
                    )
                  }
                  className="btn btn-sm"
                >
                  <PackageCheck className="size-3.5" /> Back in stock
                </button>
                <button
                  type="button"
                  disabled={working}
                  onClick={() =>
                    settle(
                      item.id,
                      "discarded",
                      {
                        title: `Discard: ${item.quantity} × ${item.label}`,
                        text: canFix
                          ? "Mark this item as discarded? It will not be added to stock."
                          : "Mark this item as discarded? It will not be added to stock, and only an Owner can change it afterwards.",
                        yes: "Yes, discard it",
                        danger: true,
                      },
                    )
                  }
                  className="btn-secondary btn-sm text-rose-700"
                >
                  <Trash2 className="size-3.5" /> Discarded
                </button>
                <button
                  type="button"
                  disabled={working}
                  onClick={() => settle(item.id, "none")}
                  className="btn-secondary btn-sm"
                >
                  Not coming back
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm font-semibold text-rose-700">
          {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="px-4 pb-3 text-sm font-semibold text-amber-800">
          {notice}
        </p>
      )}
    </section>
  );
}

export type OrderDetails = {
  name: string;
  phone: string;
  phone2: string;
  country: string;
  city: string;
  area: string;
  street: string;
  cod: string;
  shippingFee: string;
  instruction: string;
  // When the customer wants the parcel ("" when it was not said).
  deliveryTime: string;
  // The place the customer sent on WhatsApp ("" when there is none).
  pin: string;
  // The gift in the parcel ("" when there is none), and its size.
  giftNote: string;
  giftSize: string;
};

// The pencil beside the order's date. Anyone can correct every detail of the
// order; an Owner or the System Admin can also delete the order altogether.
export function EditOrder({
  orderId,
  name,
  date,
  canDelete,
  details,
  piecesOut,
  restockByDefault,
  status,
  label,
  only,
}: {
  // "delete": this is the Delete button of the page, not the pencil. It
  // opens the same "delete this order?" pop-up straight away.
  only?: "delete";
  // The order's status when the page was drawn, to notice a change meanwhile.
  status: string;
  // What the pencil is called where it sits (it opens the same pop-up).
  label?: string;
  orderId: string;
  name: string;
  // As 2026-11-27.
  date: string;
  canDelete: boolean;
  details: OrderDetails;
  // How many pieces a delete could put back into stock, and whether doing so
  // is the sensible default (it is not when the customer has them).
  piecesOut: number;
  restockByDefault: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The state the order was in when deleting was asked for: if someone else
  // moves it meanwhile, the delete stays refused until it is asked again.
  const [deleteWas, setDeleteWas] = useState(status);
  const [result, save, saving] = useActionState(editOrder.bind(null, orderId), null);
  // What the last save said when the pop-up was opened: only what a save
  // says after that is shown (an old refusal is not, on opening it again).
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [gone, remove, removing] = useActionState(deleteOrder.bind(null, orderId), null);
  // Sent by hand, so what was typed stays in the boxes when a save is refused.
  const [, startSend] = useTransition();
  const send =
    (action: (data: FormData) => void, busy: boolean) =>
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (busy) return;
      const data = new FormData(event.currentTarget);
      startSend(() => action(data));
    };
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  // Deleted: back to the list.
  const left = useRef(false);
  useEffect(() => {
    if (gone?.go && !left.current) {
      left.current = true;
      // Back to the list as it was left (its filter, sorting and page).
      if (gone.go === "/orders") returnToOrders(router);
      else router.push(gone.go);
      // The list may have been opened before: fetch it afresh, without the
      // order that is gone.
      router.refresh();
    }
  }, [gone, router]);

  const close = () => {
    setOpen(false);
    setDeleting(false);
  };
  const field = (label: string, input: React.ReactNode, wide = false) => (
    <label className={"block" + (wide ? " sm:col-span-2" : "")}>
      <span className="label">{label}</span>
      {input}
    </label>
  );

  return (
    <>
      {only === "delete" ? (
        <button
          type="button"
          data-delete-order-button
          onClick={() => {
            setOpen(true);
            setDeleteWas(status);
            setDeleting(true);
          }}
          className="btn-secondary btn-sm whitespace-nowrap text-rose-700"
        >
          <Trash2 className="size-3.5" /> Delete order
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            setAtOpen(result);
            setOpen(true);
          }}
          aria-label={label ?? "Edit this order"}
          title={label ?? "Edit this order"}
          className="ml-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded text-stone-400 hover:bg-brand-100 hover:text-brand"
        >
          <Pencil className="size-3.5" />
        </button>
      )}
      {open && deleting && (
        <Modal title={`Delete Order ${name}?`} onClose={close}>
          <form onSubmit={send(remove, removing || !!gone?.go)} data-delete-order>
            <input type="hidden" name="was" value={deleteWas} />
            <div className="space-y-3 p-4 text-sm">
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-rose-800">
                This removes the order for good, with everything recorded on it. It can&apos;t be
                undone.
              </p>
              {piecesOut > 0 ? (
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-stone-200 px-3 py-2.5">
                  <input
                    type="checkbox"
                    name="restock"
                    defaultChecked={restockByDefault}
                    className="mt-0.5 size-4 accent-[#5b4fd9]"
                  />
                  <span>
                    <span className="font-semibold">
                      Put its {piecesOut} {piecesOut === 1 ? "piece" : "pieces"} back into stock
                    </span>
                    <span className="block text-xs text-stone-500">
                      Tick this for an order entered by mistake. Leave it unticked if the customer
                      really has the pieces.
                    </span>
                  </span>
                </label>
              ) : (
                <p className="text-stone-600">Stock will not change: nothing of this order is out.</p>
              )}
              {gone?.error && (
                <p role="alert" className="font-semibold text-rose-700">
                  {gone.error}
                </p>
              )}
            </div>
            <footer className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              <button
                type="button"
                onClick={() => (only === "delete" ? close() : setDeleting(false))}
                className="btn-secondary"
              >
                {only === "delete" ? "Keep the order" : "Back"}
              </button>
              <button
                type="submit"
                disabled={removing || !!gone?.go}
                className="btn bg-rose-600 px-5 hover:bg-rose-700"
              >
                <Trash2 className="size-4" /> {removing || gone?.go ? "Deleting…" : "Delete Order"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {open && !deleting && (
        <Modal title={`Edit Order ${name}`} onClose={close} wide>
          <form onSubmit={send(save, saving)} data-edit-order>
            <div className={"grid gap-3 p-4 sm:grid-cols-4"}>
              {field(
                "FO number",
                <input
                  name="ref"
                  required
                  data-autofocus
                  defaultValue={name.startsWith("#") ? "" : name}
                  placeholder="FO001"
                  className="input font-semibold uppercase"
                />,
              )}
              {field(
                "Order date",
                <input type="date" name="orderDate" defaultValue={date} className="input" />,
              )}
              {field(
                "COD (AED)",
                <input name="cod" inputMode="decimal" defaultValue={details.cod} className="input tabular-nums" />,
              )}
              {field(
                "Delivery fee (AED)",
                <input
                  name="shippingFee"
                  inputMode="decimal"
                  defaultValue={details.shippingFee}
                  className="input tabular-nums"
                />,
              )}
              {field(
                "Receiver name",
                <input name="name" defaultValue={details.name} className="input" />,
                true,
              )}
              {field(
                "Mobile 1",
                <input name="phone" inputMode="tel" defaultValue={details.phone} className="input" />,
              )}
              {field(
                "Mobile 2",
                <input name="phone2" inputMode="tel" defaultValue={details.phone2} className="input" />,
              )}
              {field("Country", <input name="country" defaultValue={details.country} className="input" />)}
              {field("City", <input name="city" defaultValue={details.city} className="input" />)}
              {field("Area", <input name="area" defaultValue={details.area} className="input" />, true)}
              {field(
                "Street address",
                <input name="street" defaultValue={details.street} className="input" />,
                true,
              )}
              {field(
                "Instruction",
                <input name="instruction" defaultValue={details.instruction} className="input" />,
                true,
              )}
              <input type="hidden" name="deliveryTimeAsked" value="1" />
              {field(
                "Customer's delivery time",
                <input
                  name="deliveryTime"
                  defaultValue={details.deliveryTime}
                  maxLength={80}
                  placeholder="For example: After 6 PM"
                  className="input"
                />,
                true,
              )}
              <input type="hidden" name="pinAsked" value="1" />
              {field(
                "Pin location",
                <input
                  name="pin"
                  defaultValue={details.pin}
                  maxLength={1000}
                  placeholder="Paste the location from WhatsApp"
                  className="input"
                />,
                true,
              )}
              {/* The gift: left empty, the order has none. */}
              <input type="hidden" name="giftAsked" value="1" />
              {field(
                "Gift (leave empty for none)",
                <input
                  name="giftNote"
                  defaultValue={details.giftNote}
                  maxLength={120}
                  placeholder="What goes in the parcel as a gift"
                  className="input"
                />,
                true,
              )}
              {field(
                "Gift size",
                <select name="giftSize" defaultValue={details.giftSize} className="input" aria-label="Gift size">
                  <option value="">No size</option>
                  {GIFT_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>,
                true,
              )}
              {result !== atOpen && result?.error && (
                <p
                  role="alert"
                  className={"text-sm font-semibold text-rose-700 sm:col-span-4"}
                >
                  {result.error}
                </p>
              )}
            </div>
            <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              {canDelete && (
                <button
                  type="button"
                  onClick={() => {
                    setDeleteWas(status);
                    setDeleting(true);
                  }}
                  className="btn-secondary text-rose-700"
                >
                  <Trash2 className="size-4" /> Delete Order
                </button>
              )}
              <span className="ml-auto flex gap-2">
                <button type="button" onClick={close} className="btn-secondary">
                  Close
                </button>
                <button type="submit" disabled={saving} className="btn px-5">
                  {saving ? "Saving…" : "Save"}
                </button>
              </span>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}

// Beside what an Owner said about cash a rider did not collect ("paid to the
// office", "the rider owes it"): to take a wrong answer back.
export function AskShortAgain({
  orderId,
  name,
  rider,
  amount,
  was,
}: {
  orderId: string;
  name: string;
  rider: string;
  amount: string;
  was: "paid" | "owes";
}) {
  const [working, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {" "}
      <button
        type="button"
        disabled={working}
        data-short-again
        onClick={async () => {
          const sure = await confirmBox(
            was === "owes"
              ? `${rider} no longer owes the ${amount} of ${name}: it comes off their cash.\n\nIt is back under Cash missing on Riders, to say again what it is.`
              : `The ${amount} of ${name} no longer counts as paid to the office.\n\nIt is back under Cash missing on Riders, to say again what it is.`,
            { title: "Ask again?", yes: "Ask again" },
          );
          if (!sure) return;
          startWork(async () => {
            const result = await askShortAgain(orderId, was).catch(() => ({
              error: "It could not be saved. Check the connection and try again.",
            }));
            setError(result?.error ?? null);
          });
        }}
        className="cursor-pointer font-semibold text-brand hover:underline"
      >
        Ask again
      </button>
      {error && (
        <span role="alert" className="block font-semibold text-rose-700">
          {error}
        </span>
      )}
    </>
  );
}

// On a returned order: whether the customer's money has been sent back yet,
// with a button to say so (or to undo it).
export function RefundSent({
  orderId,
  sentAt,
  amount,
}: {
  orderId: string;
  sentAt: string | null;
  amount: string;
}) {
  const [working, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const mark = (sent: boolean) =>
    startWork(async () => {
      const result = await markRefund(orderId, sent);
      setError(result?.error ?? null);
    });

  return (
    <div data-refund-sent className="mt-1.5 flex flex-wrap items-center gap-2 text-xs font-semibold">
      {sentAt ? (
        <>
          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-700">
            Sent {sentAt}
          </span>
          <button
            type="button"
            disabled={working}
            onClick={() => mark(false)}
            className="cursor-pointer text-brand hover:underline"
          >
            Undo
          </button>
        </>
      ) : (
        <>
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">Not sent yet</span>
          <button
            type="button"
            disabled={working}
            onClick={async () => {
              if (
                await confirmBox(`Mark the refund of ${amount} as sent to the customer?`, {
                  title: "Refund sent",
                  yes: "Yes, it was sent",
                })
              ) {
                mark(true);
              }
            }}
            className="btn btn-sm"
          >
            Mark as sent
          </button>
        </>
      )}
      {error && (
        <span role="alert" className="w-full text-rose-700">
          {error}
        </span>
      )}
    </div>
  );
}

export type EditorProduct = {
  id: string;
  name: string;
  price2: number | null;
  price3: number | null;
  price4: number | null;
  // Printed to order: each piece has a print chosen by the customer.
  printed: boolean;
  variants: { id: string; size: string | null; color: string | null; price: number; stock: number }[];
};

type EditorLine = {
  key: number;
  productId: string;
  variantId: string;
  print: string | null;
  quantity: string;
  // Empty means "the product's own price"; a typed price is used as it is.
  unitPrice: string;
  // For a line that was on the order already: the item it was, and the
  // product's prices on the day the order was taken. While the line stays
  // that item, "the product's own price" means those, not today's.
  was?: LineWas;
};
type LineWas = {
  variantId: string;
  price: number;
  price2: number | null;
  price3: number | null;
  price4: number | null;
};

// "Edit items" on an order, for a System Admin: change what is in the order.
// Stock follows when it is saved: pieces added are taken out of stock, pieces
// removed go back.
export function ItemsEditor({
  orderId,
  name,
  currency,
  cod,
  products,
  prints,
  lines,
  missing,
  sentOut,
  exchangedWith,
}: {
  orderId: string;
  name: string;
  currency: string;
  cod: number;
  products: EditorProduct[];
  // The prints offered on the products that are printed to order.
  prints: PrintChoice[];
  // Per size and color: how many of the pieces this order holds are not on
  // the shelf (the order was taken for more than there were).
  missing: Record<string, number>;
  // Already sent out: it can no longer be "waiting for stock".
  sentOut: boolean;
  // The order that replaced this one in an exchange, if any: its pieces
  // are then the ones that come back.
  exchangedWith: string | null;
  // What the order holds now. A price that is the product's own is passed
  // as null, so it keeps following the product's multi-piece prices.
  // `was`: the product's prices on the day of the order, for such a line.
  lines: { variantId: string; print: string | null; quantity: number; unitPrice: number | null; was?: LineWas }[];
}) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(editOrderItems.bind(null, orderId), null);
  // (As above: an old refusal is not shown when the pop-up is opened again.)
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [seen, setSeen] = useState(result);
  const productOfVariant = (variantId: string) =>
    products.find((product) => product.variants.some((v) => v.id === variantId));
  const start = (): EditorLine[] =>
    lines.map((line, index) => ({
      key: index,
      productId: productOfVariant(line.variantId)?.id ?? "",
      variantId: line.variantId,
      print: line.print,
      quantity: String(line.quantity),
      unitPrice: line.unitPrice === null ? "" : line.unitPrice.toFixed(2),
      was: line.was,
    }));
  // A piece here has no print though its product has: it may have been sold
  // plain, before its customers could choose one.
  const soldPlain = lines.some(
    (line) => line.print === NO_PRINT || (!line.print && productOfVariant(line.variantId)?.printed),
  );
  const [rows, setRows] = useState<EditorLine[]>(start);
  const [codText, setCodText] = useState(cod.toFixed(2));
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }

  const change = (key: number, patch: Partial<EditorLine>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  // What this order already holds of an item counts as available to it.
  const held = (variantId: string) =>
    lines.filter((line) => line.variantId === variantId).reduce((sum, line) => sum + line.quantity, 0);
  // What this order can have of an item without being short: the pieces it
  // holds that are really there, plus whatever is free on the shelf. (The
  // shelf goes to the oldest orders first, so stock below zero is not
  // necessarily this order's shortage.)
  const available = (variant: { id: string; stock: number }) =>
    Math.max(0, variant.stock) + held(variant.id) - (missing[variant.id] ?? 0);

  // Multi-piece prices, worked out the same way as on Create Order: for each
  // product, the pieces on lines that use the product's own price are counted
  // in order; the first costs the full price, the next ones what the table says.
  const counted = new Map<string, { pieces: number; one: number }>();
  const priced = rows.map((row) => {
    const product = products.find((p) => p.id === row.productId);
    const variant = product?.variants.find((v) => v.id === row.variantId);
    const quantity = Number(row.quantity);
    const okQuantity = Number.isInteger(quantity) && quantity >= 1;
    if (!product || !variant || !okQuantity) {
      return { row, product, variant, ready: false, unit: 0, listPrice: variant?.price ?? 0, discount: 0, total: 0, short: false };
    }
    const typed = row.unitPrice.trim();
    // The prices of the day of the order, while the line is still that item.
    const then = row.was && row.was.variantId === variant.id ? row.was : null;
    const listPrice = then ? then.price : variant.price;
    const unit = typed === "" ? listPrice : Number(typed);
    if (!Number.isFinite(unit) || unit < 0) {
      return { row, product, variant, ready: false, unit: 0, listPrice: variant?.price ?? 0, discount: 0, total: 0, short: false };
    }
    let total = quantity * unit;
    if (typed === "") {
      const tally = counted.get(product.id) ?? { pieces: 0, one: listPrice };
      let cents = 0;
      for (let piece = 0; piece < quantity; piece++) {
        tally.pieces++;
        cents += Math.round(
          Math.min(listPrice, pieceCost(tally.one, then ?? product, tally.pieces)) * 100,
        );
      }
      counted.set(product.id, tally);
      total = cents / 100;
    }
    const taken = rows
      .filter((other) => other.variantId === variant.id)
      .reduce((sum, other) => sum + (Number(other.quantity) || 0), 0);
    return {
      row,
      product,
      variant,
      ready: true,
      unit,
      listPrice,
      discount: Math.max(0, Math.round((quantity * unit - total) * 100) / 100),
      total,
      short: taken > available(variant),
    };
  });
  // Pieces that are not in stock are said, and can still be saved.
  const allReady = priced.length > 0 && priced.every((line) => line.ready);
  const itemsTotal = priced.reduce((sum, line) => sum + line.total, 0);
  const money = (value: number) => `${currency} ${value.toFixed(2)}`;
  const what = (v: { size: string | null; color: string | null }) =>
    [v.size, v.color].filter(Boolean).join(" ") || "One kind";

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setRows(start());
          setCodText(cod.toFixed(2));
          setAtOpen(result);
          setOpen(true);
        }}
        className="btn-secondary btn-sm ml-auto"
      >
        <Pencil className="size-3.5" /> Edit items
      </button>
      {open && (
        <Modal
          wide
          title={`Edit the items of Order ${name}`}
          subtitle="Stock follows when you save: pieces added are taken out of stock, pieces removed go back."
          onClose={() => setOpen(false)}
        >
          <form action={save} data-items-editor>
            <input
              type="hidden"
              name="items"
              value={JSON.stringify(
                priced
                  .filter((line) => line.ready)
                  .map((line) => ({
                    variantId: line.variant!.id,
                    quantity: Number(line.row.quantity),
                    unitPrice: line.unit,
                    discount: line.discount,
                    print: line.product!.printed || line.row.print ? line.row.print : null,
                  })),
              )}
            />
            <div className="space-y-2 p-4">
              {exchangedWith && (
                <p
                  data-edit-exchanged
                  className="rounded-lg border border-brand-100 bg-brand-50 px-3 py-2 text-xs text-stone-700"
                >
                  This order was exchanged with <b>{exchangedWith}</b>, so its pieces are the ones
                  that come back. A piece that stays keeps how it was settled (back in stock,
                  discarded…). A piece you add is taken out of stock and waits to come back: mark it
                  on {exchangedWith} once it does.
                </p>
              )}
              {priced.map(({ row, product, variant, ready, total, short, listPrice }) => (
                <div
                  key={row.key}
                  data-edit-line
                  className="grid items-center gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_5rem_6.5rem_6.5rem_2.25rem]"
                >
                  <select
                    aria-label="Product"
                    value={row.productId}
                    onChange={(event) =>
                      change(row.key, { productId: event.target.value, variantId: "", print: null, unitPrice: "" })
                    }
                    className="input"
                  >
                    <option value="">Choose product…</option>
                    {products.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Size and color"
                    value={row.variantId}
                    disabled={!product}
                    onChange={(event) => change(row.key, { variantId: event.target.value, unitPrice: "" })}
                    className="input"
                  >
                    <option value="">Size and color…</option>
                    {product?.variants.map((option) => (
                      <option key={option.id} value={option.id}>
                        {what(option)} — {available(option)} available
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Quantity"
                    inputMode="numeric"
                    value={row.quantity}
                    onChange={(event) => change(row.key, { quantity: event.target.value })}
                    className={"input text-center tabular-nums " + (short ? "border-amber-500" : "")}
                  />
                  <input
                    aria-label="Unit price"
                    inputMode="decimal"
                    value={row.unitPrice}
                    placeholder={variant ? listPrice.toFixed(2) : "0.00"}
                    onChange={(event) => change(row.key, { unitPrice: event.target.value })}
                    className="input text-right tabular-nums"
                  />
                  <span data-edit-total className="text-right text-sm font-bold tabular-nums">
                    {ready ? money(total) : "—"}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove item"
                    onClick={() => setRows((current) => current.filter((other) => other.key !== row.key))}
                    className="btn-secondary px-2.5 text-rose-700"
                  >
                    <Trash2 className="size-4" />
                  </button>
                  {(product?.printed || row.print) && (
                    <div className="sm:col-span-6">
                      <PrintPicker
                        prints={prints}
                        plain={soldPlain}
                        value={row.print}
                        color={variant?.color}
                        onChange={(chosen) => change(row.key, { print: chosen })}
                      />
                    </div>
                  )}
                  {short && variant && (
                    <p data-edit-short className="text-xs font-semibold text-amber-800 sm:col-span-6">
                      Only {available(variant)} of this {available(variant) === 1 ? "is" : "are"} in
                      stock. It can still be saved
                      {sentOut ? "." : ": the order will show as waiting for stock."}
                    </p>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setRows((current) => [
                    ...current,
                    {
                      key: Math.max(-1, ...current.map((row) => row.key)) + 1,
                      productId: products.length === 1 ? products[0].id : "",
                      variantId: "",
                      print: null,
                      quantity: "1",
                      unitPrice: "",
                    },
                  ])
                }
                className="btn-secondary btn-sm"
              >
                <Plus className="size-3.5" /> Add item
              </button>

              <div className="mt-2 flex flex-wrap items-end justify-end gap-4 border-t border-stone-200 pt-3 text-sm">
                <p className="tabular-nums">
                  Items come to <b data-edit-sum>{money(itemsTotal)}</b>
                </p>
                <label className="block">
                  <span className="label">COD ({currency})</span>
                  <input
                    name="cod"
                    aria-label="COD"
                    inputMode="decimal"
                    value={codText}
                    onChange={(event) => setCodText(event.target.value)}
                    className="input w-32 text-right font-bold tabular-nums"
                  />
                </label>
              </div>
              <p className="text-right text-xs text-stone-500">
                The COD is what the customer pays. It is not changed for you: set it here if the
                items changed what they owe.
              </p>
              {result !== atOpen && result?.error && (
                <p role="alert" className="text-sm font-semibold text-rose-700">
                  {result.error}
                </p>
              )}
            </div>
            <footer className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
                Close
              </button>
              <button type="submit" disabled={saving || !allReady} className="btn px-5">
                {saving ? "Saving…" : "Save items"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
